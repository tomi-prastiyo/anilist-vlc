const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');
const extDir = path.join(rootDir, 'extensions', 'chrome');
const releaseDir = path.join(rootDir, 'release');

const manifest = JSON.parse(
  fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'),
);
const version = manifest.version || '1.0.0';
const outputZip = path.join(releaseDir, `AniList-Web-Sync-${version}.zip`);

fs.mkdirSync(releaseDir, { recursive: true });
if (fs.existsSync(outputZip)) {
  fs.unlinkSync(outputZip);
}

if (process.platform === 'win32') {
  const sourceGlob = path.join(extDir, '*');
  execFileSync(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${sourceGlob.replace(/'/g, "''")}' -DestinationPath '${outputZip.replace(/'/g, "''")}' -Force`,
    ],
    { stdio: 'inherit' },
  );
} else {
  execFileSync('zip', ['-r', outputZip, '.'], {
    cwd: extDir,
    stdio: 'inherit',
  });
}

const stats = fs.statSync(outputZip);
console.log(
  `Created ${path.relative(rootDir, outputZip)} (${stats.size} bytes)`,
);
