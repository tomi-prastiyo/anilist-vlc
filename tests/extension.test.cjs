const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const hostUtils = require('../extensions/chrome/shared/hostUtils.js');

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
  const bilibiliSrc = fs.readFileSync(path.join(extDir, 'content/bilibili.js'), 'utf8');
  const disneySrc = fs.readFileSync(path.join(extDir, 'content/disneyplus.js'), 'utf8');
  const customSiteSrc = fs.readFileSync(path.join(extDir, 'content/customSite.js'), 'utf8');

  assert.ok(backgroundSrc.includes('chrome.permissions.onAdded'));
  assert.ok(backgroundSrc.includes('GET_MEDIA_SESSION'));
  assert.ok(backgroundSrc.includes('chrome.tabs.query'));
  assert.ok(backgroundSrc.includes('getRegisteredContentScripts'));
  assert.ok(backgroundSrc.includes('matchOriginAsFallback'));
  assert.ok(backgroundSrc.includes('allFrames: true'));
  assert.ok(backgroundSrc.includes('resolveTabMetaFallback'));
  assert.ok(backgroundSrc.includes('activeFrameByTab'));
  assert.ok(backgroundSrc.includes('iframeNotice'));
  assert.ok(backgroundSrc.includes("js: ['shared/hostUtils.js', 'shared/syncClient.js', 'content/iframePlayer.js']"));
  assert.ok(backgroundSrc.includes('playbackRate: request.data?.playbackRate'));
  assert.ok(backgroundSrc.includes('lastSync'));
  assert.ok(backgroundSrc.includes('SLIDER_SELECTOR'));
  assert.ok(syncClientSrc.includes('shadowRoot'));
  assert.ok(syncClientSrc.includes('seekable'));
  assert.ok(syncClientSrc.includes('loadedmetadata'));
  assert.ok(syncClientSrc.includes("'ratechange'"));
  assert.ok(syncClientSrc.includes("'playing'"));
  assert.ok(syncClientSrc.includes('resolveVideoTiming'));
  assert.equal(syncClientSrc.includes('roots.pop()'), false);
  assert.ok(syncClientSrc.includes('isBufferWindowVideo'));
  assert.ok(syncClientSrc.includes('altTitles'));
  assert.ok(bilibiliSrc.includes('.bstar-meta__origin-name-content'));
  assert.ok(bilibiliSrc.includes('parseBilibiliMetadata'));
  assert.ok(disneySrc.includes('isExcludedContainer'));
  assert.ok(disneySrc.includes('computeAnchoredTime'));
  assert.ok(customSiteSrc.includes('bindVideoEvents'));
  assert.ok(customSiteSrc.includes('hasIframe'));
  assert.ok(customSiteSrc.includes('h1HasEp'));
  assert.equal(popupSrc.includes('*://${host}/*'), false);
  const popupHtmlSrc = fs.readFileSync(path.join(extDir, 'popup/index.html'), 'utf8');
  assert.ok(popupHtmlSrc.includes('iframe-notice'));
  assert.ok(popupHtmlSrc.includes('../icons/icon.png'));
  assert.ok(popupHtmlSrc.includes('toggle-hiyori-theme'));
  assert.ok(popupSrc.includes('enable_hiyori_theme'));
  assert.ok(popupSrc.includes('no-hiyori'));

  for (const cs of manifest.content_scripts) {
    assert.ok(cs.js.includes('shared/hostUtils.js'), `Missing hostUtils in ${cs.matches}`);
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

test('Chrome extension hostUtils normalizes hosts, builds explicit origins, and strips brand suffixes', () => {
  assert.equal(hostUtils.normalizeHost('https://www.disneyplus.com/id-id'), 'disneyplus.com');
  assert.equal(hostUtils.normalizeHost('https://animepahe.pw:443/anime'), 'animepahe.pw');
  assert.equal(hostUtils.normalizeHost('https://animepahe.ch/'), 'animepahe.ch');
  assert.equal(hostUtils.isValidHost('animepahe.ch'), true);
  assert.deepEqual(hostUtils.buildHostOrigins('https://animepahe.ch/'), [
    'https://animepahe.ch/*',
    'https://*.animepahe.ch/*',
    'http://animepahe.ch/*',
    'http://*.animepahe.ch/*',
  ]);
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
  assert.equal(
    hostUtils.stripSiteBrandSuffix(
      'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia E1 - Aku Mencoba Internet - Bstation',
      'bilibili',
    ),
    'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia E1 - Aku Mencoba Internet',
  );
  assert.equal(
    hostUtils.stripSiteBrandSuffix("The World's Strongest Witch HD | bilibili", 'bilibili'),
    "The World's Strongest Witch HD",
  );
});

test('Chrome extension hostUtils handles Disney+ titles, S1:E5, MediaSession, and anchored clocks', () => {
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
    hostUtils.parseEpisodeMetadata(
      'Nia Liston: The Merciless Maiden Episode 11 English Subbed',
      '',
      'animepahe',
    ),
    { title: 'Nia Liston: The Merciless Maiden', episode: '11' },
  );
  assert.deepEqual(
    hostUtils.parseEpisodeMetadata(
      'Watch Nia Liston: The Merciless Maiden Episode 11 English Subbed | Animepahe',
      '',
      'animepahe',
    ),
    { title: 'Nia Liston: The Merciless Maiden', episode: '11' },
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
  assert.deepEqual(hostUtils.parseClockToSeconds('1:02:15'), {
    seconds: 3735,
    isRemaining: false,
  });
  assert.equal(hostUtils.parseClockToSeconds('invalid'), null);

  assert.deepEqual(hostUtils.parseAriaTimeText('13:05 of 24:00'), {
    time: 785,
    length: 1440,
  });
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
      { playerTime: 785, playerLength: 1440, videoTime: 339 },
      10,
    ),
    { time: 785, length: 1440, stale: true },
  );

  assert.equal(
    hostUtils.extractSeasonAndEpisode('Artist - 01', { allowDash: false }),
    null,
  );
  assert.equal(
    hostUtils.extractSeasonAndEpisode('Muse Anime - 01', { allowDash: true })?.episode,
    1,
  );

  // resolvePlaybackTiming: standard video, HLS non-zero PTS offset, UI clock override, rate sanitization
  assert.deepEqual(
    hostUtils.resolvePlaybackTiming({
      videoTime: 125.44,
      videoDuration: 1440,
      playbackRate: 1.25,
    }),
    { time: 125.4, length: 1440, playbackRate: 1.25 },
  );
  assert.deepEqual(
    hostUtils.resolvePlaybackTiming({
      videoTime: 3650,
      videoDuration: 5040,
      seekStart: 3600,
      seekEnd: 5040,
      playbackRate: 1,
    }),
    { time: 50, length: 1440, playbackRate: 1 },
  );
  assert.deepEqual(
    hostUtils.resolvePlaybackTiming({
      videoTime: 15,
      videoDuration: 120,
      isBufferWindow: true,
      uiTiming: { time: 620, length: 1440 },
      playbackRate: 10,
    }),
    { time: 620, length: 1440, playbackRate: 1 },
  );
  assert.deepEqual(
    hostUtils.resolvePlaybackTiming({
      videoTime: 400,
      videoDuration: 1440,
      uiTiming: { time: 600, length: 1440 },
      playbackRate: 0.1,
    }),
    { time: 600, length: 1440, playbackRate: 1 },
  );
});

test('Chrome extension hostUtils extracts Bilibili season IDs, locales, HTML titles, and altTitles', () => {
  assert.equal(
    hostUtils.extractBilibiliSeasonId('/id/play/2432827?bstar_from=bstar-web.my-history-all.0.0'),
    '2432827',
  );
  assert.equal(hostUtils.extractBilibiliSeasonId('/en/play/2432827/31511041'), '2432827');
  assert.equal(hostUtils.extractBilibiliSeasonId('/id/video/4801902997936640'), '');

  assert.equal(hostUtils.extractBilibiliLocale('/id/play/2432827'), 'id');
  assert.equal(hostUtils.extractBilibiliLocale('/EN/play/2432827/31511041'), 'en');
  assert.equal(hostUtils.extractBilibiliLocale('/play/2432827'), '');

  assert.equal(
    hostUtils.cleanBilibiliTitle('Firefly Wedding(Indo Dub) HD | bilibili'),
    'Firefly Wedding',
  );
  assert.equal(
    hostUtils.cleanBilibiliTitle('Yomi no Tsugai (Dub Indo) - Bstation'),
    'Yomi no Tsugai',
  );

  const enHtml =
    '<html><head><title>The World&#39;s Strongest Witch E1 - I Tried Using the Internet! - Bstation</title>' +
    '<meta property="og:title" content="The World&#39;s Strongest Witch HD | bilibili"></head>' +
    '<body><h1 class="bstar-meta__title bstar-meta__ogv-title"><a href="//www.bilibili.tv/en/media/2432827">The World&#39;s Strongest Witch</a></h1></body></html>';
  assert.equal(hostUtils.extractBilibiliTitleFromHtml(enHtml), "The World's Strongest Witch");

  assert.deepEqual(
    hostUtils.parseBilibiliMetadata({
      documentTitle:
        'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia E1 - Aku Mencoba Internet - Bstation',
      metaTitle: 'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia',
      originName: '世界最強の魔女、始めました。',
      aliases: [],
      activeEpisodeText: 'E1',
      englishTitle: "The World's Strongest Witch",
    }),
    {
      title: 'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia',
      episode: '1',
      altTitles: ["The World's Strongest Witch", '世界最強の魔女、始めました。'],
    },
  );

  assert.deepEqual(
    hostUtils.parseBilibiliMetadata({
      documentTitle: 'Pernikahan Kunang-kunang(Indo Dub) E1 - Bstation',
      metaTitle: 'Pernikahan Kunang-kunang(Indo Dub)',
      originName: 'ホタルの嫁入り',
      englishTitle: 'Firefly Wedding(Indo Dub)',
    }),
    {
      title: 'Pernikahan Kunang-kunang',
      episode: '1',
      altTitles: ['Firefly Wedding', 'ホタルの嫁入り'],
    },
  );

  assert.deepEqual(
    hostUtils.parseBilibiliMetadata({
      documentTitle: '(Tensura) Bereinkarnasi Malah Menjadi Slime E1 - Keseharian Baru - Bstation',
      metaTitle: '(Tensura) Bereinkarnasi Malah Menjadi Slime',
      originName: '転生したらスライムだった件 第四期',
      englishTitle: 'That Time I Got Reincarnated as a Slime Season 4',
    }),
    {
      title: '(Tensura) Bereinkarnasi Malah Menjadi Slime',
      episode: '1',
      altTitles: [
        'That Time I Got Reincarnated as a Slime Season 4',
        '転生したらスライムだった件 第四期',
      ],
    },
  );

  assert.deepEqual(
    hostUtils.parseBilibiliMetadata({
      documentTitle: 'Sasaki dan Pipi S2 E1 - Ibu dan Anak - Bstation',
      metaTitle: 'Sasaki dan Pipi S2',
      originName: '佐々木とピーちゃん Season 2',
      englishTitle: 'Sasaki and Peeps Season2',
    }),
    {
      title: 'Sasaki dan Pipi Season 2',
      episode: '1',
      altTitles: ['Sasaki and Peeps Season2', '佐々木とピーちゃん Season 2', 'Sasaki dan Pipi S2'],
    },
  );

  assert.deepEqual(
    hostUtils.parseBilibiliMetadata({
      documentTitle: 'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia - Bstation',
      metaTitle: 'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia',
      originName: '世界最強の魔女、始めました。',
      activeEpisodeText: 'E5',
    }),
    {
      title: 'Aku Memulai Hidup Sebagai Penyihir Terkuat di Dunia',
      episode: '5',
      altTitles: ['世界最強の魔女、始めました。'],
    },
  );

  assert.deepEqual(
    hostUtils.parseBilibiliMetadata({
      documentTitle: 'Foufo (2026) - Bstation',
      metaTitle: 'Foufo (2026)',
      originName: '',
    }),
    {
      title: 'Foufo (2026)',
      episode: '',
      altTitles: [],
    },
  );
});
