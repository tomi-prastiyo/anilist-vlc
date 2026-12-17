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
  const disneySrc = fs.readFileSync(path.join(extDir, 'content/disneyplus.js'), 'utf8');
  const customSiteSrc = fs.readFileSync(path.join(extDir, 'content/customSite.js'), 'utf8');

  assert.ok(backgroundSrc.includes('chrome.permissions.onAdded'));
  assert.ok(backgroundSrc.includes('GET_MEDIA_SESSION'));
  assert.ok(backgroundSrc.includes('chrome.tabs.query'));
  assert.ok(backgroundSrc.includes('lastSync'));
  assert.ok(backgroundSrc.includes('SLIDER_SELECTOR'));
  assert.ok(syncClientSrc.includes('shadowRoot'));
  assert.ok(syncClientSrc.includes('seekable'));
  assert.equal(syncClientSrc.includes('roots.pop()'), false);
  assert.ok(syncClientSrc.includes('isBufferWindowVideo'));
  assert.ok(disneySrc.includes('isExcludedContainer'));
  assert.ok(disneySrc.includes('computeAnchoredTime'));
  assert.ok(customSiteSrc.includes('bindVideoEvents'));
  assert.equal(popupSrc.includes('*://${host}/*'), false);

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
});
