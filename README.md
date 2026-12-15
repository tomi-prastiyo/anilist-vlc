<div align="center">
  <img src="assets/icon.png" width="128" alt="AniList VLC Sync Logo" />
  <h1>AniList VLC Sync</h1>
  <p><strong>Automatically track your anime playback across VLC Media Player and web streaming platforms, sync episodes &amp; watch dates to AniList, and showcase live status on Discord Rich Presence.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/version-v1.3.0-3b82f6?style=for-the-badge" alt="Version v1.3.0" />
    <img src="https://img.shields.io/badge/node-%3E%3D22.23.5-22c55e?style=for-the-badge&logo=node.js&logoColor=white" alt="Node.js >= 22.23.5" />
    <img src="https://img.shields.io/badge/electron-45.x-47848f?style=for-the-badge&logo=electron&logoColor=white" alt="Electron 45" />
    <img src="https://img.shields.io/badge/chrome%20extension-MV3-f59e0b?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome Extension MV3" />
    <img src="https://img.shields.io/badge/license-ISC-64748b?style=for-the-badge" alt="ISC License" />
  </p>

  <p>
    <a href="#features">Features</a> •
    <a href="#supported-sources">Supported Sources</a> •
    <a href="#installation">Installation</a> •
    <a href="#configuration">Configuration</a> •
    <a href="#how-it-works">How It Works</a> •
    <a href="#troubleshooting">Troubleshooting</a> •
    <a href="#development">Development</a> •
    <a href="#license">License</a>
  </p>
</div>

---

## Overview

**AniList VLC Sync** is a lightweight desktop companion and Manifest V3 Chrome Extension built for anime viewers who watch locally in **VLC Media Player** or stream online across multiple websites. It runs quietly in the system tray, resolves titles accurately against your AniList library, updates episode progress and watch dates once playback crosses your configured threshold, and keeps your Discord profile updated in real time.

<div align="center">
  <img src="assets/dashboard_preview.png" alt="AniList VLC Sync Dashboard Preview" width="840" />
</div>

---

<a id="features"></a>
## Key Features

### Multi-Source Playback Tracking
- **VLC Media Player Integration**: Polls VLC's Lua HTTP Web Interface directly over localhost with a one-click **Test Connection** tool in Settings.
- **Built-in Web Browser Support**: Tracks **Crunchyroll**, **Bilibili**, **YouTube (Muse Asia / Ani-One)**, and **Disney+ / Hotstar** natively via `AniList-Web-Sync-1.3.0.zip`.
- **Custom Streaming Sites**: Add any streaming domain directly from the extension popup using Chrome `optional_host_permissions`, including iframe-embedded video players.
- **Automatic Source Switching**: Seamlessly prioritizes active playback between VLC and browser tabs via `MultiMediaPlayerAdapter` without manual toggling.

### Smart Title Parsing & 3-Tier AniList Resolution
- **Clean Metadata Extraction**: Strips release groups, codecs, resolution tags, seasons, and release years while preserving episode hints and remake years via `AnimeTitleParser`.
- **3-Tier Matching Priority**: Prioritizes your **Tier 1** (`CURRENT` / `REPEATING`) list, falls back to **Tier 2** (`PLANNING`), and searches the full AniList catalog (**Tier 3**) with `RELEASING` boosts for ongoing remakes.
- **Duration-Aware Movie vs. TV Disambiguation**: Distinguishes Movies from TV series using video duration without misclassifying 1-hour TV premieres.
- **OVA & Status Protection**: Prevents false matches against OVA side entries when watching a main TV series and avoids unintended downgrades on `COMPLETED` entries.
- **Translation Fallback**: Uses a lightweight title translation fallback when romanized/localized titles fail initial search lookup.

### Reliable AniList Auto-Sync & Date Tracking
- **Configurable Threshold**: Automatically syncs once playback passes your threshold percentage (**10%–100%**, default **80%**) for videos at least 60 seconds long.
- **One-Click Manual Sync**: Trigger updates immediately from the Dashboard using **Sync Now**.
- **Movie Support**: Automatically defaults `MOVIE` and single-episode entries without parsed episode numbers to **Episode `1`**.
- **Automatic Watch Dates**: Sets AniList `startedAt` and `completedAt` dates automatically — and cleanly overwrites watch dates when rewatching under `REPEATING`.
- **Rate Limit & Cache Guardrails**: Respects AniList's **90 requests/minute** quota with retry handling, TTL caches (`TtlCache`), and a live **AniList API Quota** progress bar in the Dashboard.

### Discord Rich Presence
- **Clean Watching Status**: Publishes an `ActivityType.Watching` (`type: 3`) status with `statusDisplayType: 2` so your anime title appears directly in Discord live status views.
- **Rich Episode & Movie Formatting**:
  - Playing series: `Ep X of Y · ★ Score` (or `Ep X · ★ Score`)
  - Playing movie: `Movie · ★ Score`
  - Paused state: `⏸ Ep X · Paused (MM:SS / MM:SS)` or `⏸ Movie · Paused (MM:SS / MM:SS)`
- **Platform Attribution & Quick Links**: Shows `Watching on VLC` / `Watching on Disney+` (etc.) alongside your AniList handle, drift-checked playback timestamps, and **View Anime** / **AniList Profile** URL buttons.

### Desktop Experience
- **Background System Tray**: Minimizes to the Windows tray on close, prevents duplicate app instances (`requestSingleInstanceLock`), and supports instant reconnect/restart.
- **Selective Service Restart**: Saving settings only restarts backend services that actually changed (`vlc`, `discord`, or `sync`).
- **One-Step OAuth PIN Login**: Authorize via AniList OAuth PIN (`https://anilist.co/api/v2/oauth/pin`) and automatically load your AniList username, user ID, and avatar.

---

<a id="supported-sources"></a>
## Supported Sources

| Source | Method | Capabilities & Notes |
| --- | --- | --- |
| **VLC Media Player** | Lua HTTP (`127.0.0.1:8080`) | Filename & metadata parsing, accurate seek/pause state, Test Connection button |
| **Crunchyroll** | Chrome Extension (Built-in) | Automatic series & episode detection (`content/crunchyroll.js`) |
| **Bilibili** | Chrome Extension (Built-in) | Automatic anime title & episode sync (`content/bilibili.js`) |
| **YouTube** | Chrome Extension (Built-in) | Tracks anime uploads such as Muse Asia & Ani-One (`content/youtube.js`) |
| **Disney+ / Hotstar** | Chrome Extension (Built-in) | Pre-order Shadow DOM video detection, Shaka/DASH seekable handling, delta-anchor timeline (`content/disneyplus.js`) |
| **Custom Sites** | Chrome Extension (Dynamic) | Add domains from popup (e.g. `animepahe.pw`); supports main page (`customSite.js`) & embedded `<iframe>` players (`iframePlayer.js`) |

---

<a id="installation"></a>
## Installation

### 1. Install the Desktop App
1. Go to the [Releases](../../releases) page on GitHub.
2. Download `AniList VLC Sync Setup 1.3.0.exe`.
3. Run the installer and launch **AniList VLC Sync**.

### 2. Configure Playback Trackers

#### Option A: VLC Media Player
1. Open **VLC Media Player** and go to **Tools > Preferences** (or press `Ctrl + P`).
2. Under **Show settings** (bottom left), select **All**.
3. Navigate to **Interface > Main interfaces** and check **Web**.
4. Expand **Main interfaces**, select **Lua**, and under **Lua HTTP** enter a **Password** (for example `1234`).
5. Click **Save** and restart VLC completely.
6. In **AniList VLC Sync > Settings**, confirm **Host** (`127.0.0.1`), **HTTP Port** (`8080`), enter the same **HTTP Password**, click **Test Connection**, and then **Save Changes**.

#### Option B: Chrome Extension (`AniList-Web-Sync-1.3.0.zip`)
1. Download `AniList-Web-Sync-1.3.0.zip` from [Releases](../../releases).
2. Extract the archive into a permanent folder (do not delete this folder after loading).
3. Open Chrome (or Edge / Brave) and go to `chrome://extensions/`.
4. Toggle **Developer mode** ON in the top-right corner.
5. Click **Load unpacked** and select the extracted extension folder.
6. Start watching on **Crunchyroll**, **Bilibili**, **YouTube (Muse Asia / Ani-One)**, or **Disney+ / Hotstar** — playback will automatically appear on the desktop Dashboard.

> **Adding Custom Streaming Sites**
> 1. Click the **AniList Web Sync** extension icon in Chrome while on your streaming site (or open the popup anytime).
> 2. Confirm the **Desktop Port** matches your app setting (`47392` by default).
> 3. Under **Custom Sites**, enter the site domain (for example `animepahe.pw`) and click **Add**.
> 4. Accept Chrome's permission prompt for that origin so the tracker can attach to the video player.

### 3. Connect AniList & Discord
1. Open **AniList VLC Sync > Settings**:
   - Under **AniList OAuth Credentials**, enter your AniList **Client ID**, **Client Secret**, and verify **Redirect URI** (`https://anilist.co/api/v2/oauth/pin`).
   - Under **Discord Rich Presence**, toggle **Enable Discord Rich Presence** ON and enter your **Discord Application Client ID** (optional if configured via environment variables).
   - Click **Save Changes**.
2. Go to the **Dashboard**, click **Sign In** on the **AniList Sync** card, authorize in your browser, copy the PIN shown by AniList, and paste it into the app modal.

---

<a id="configuration"></a>
## Configuration

### Application Settings

| Setting | Default | Valid Range / Format | Description |
| --- | --- | --- | --- |
| **VLC Host** | `127.0.0.1` | Hostname / IP | Address where VLC Lua HTTP runs |
| **VLC HTTP Port** | `8080` | `1 – 65535` | Port matching VLC Lua HTTP settings |
| **VLC HTTP Password** | *(empty)* | String | Password configured in VLC Lua HTTP |
| **Auto-Sync Threshold (%)** | `80` | `10 – 100` | Playback percentage required to auto-sync |
| **Polling Interval (seconds)** | `5` (`5000 ms`) | `2 – 60` (`2000 – 60000 ms`) | How frequently VLC playback is polled |
| **Web Extension Server Port** | `47392` | `1 – 65535` | Local HTTP port listening for Chrome Extension payloads |
| **Discord Rich Presence** | `Enabled` | Boolean + Client ID | Displays current anime status via local Discord desktop IPC |

### Local Storage & Logs
- **Configuration file**: `~/.anilist-vlc/config.json` (atomic writes via temporary file rename)
- **Logs directory**: `~/.anilist-vlc/logs/` (`combined.log` and `error.log`)

### Optional `.env` Fallback Variables
For development or headless overrides (see [`.env.example`](.env.example)), `ConfigStore` also reads environment variables via `dotenv`:

```dotenv
VLC_HOST=127.0.0.1
VLC_PORT=8080
VLC_PW=your-vlc-password

ANILIST_CLIENT_ID=your-anilist-client-id
ANILIST_CLIENT_SECRET=your-anilist-client-secret
ANILIST_REDIRECT=https://anilist.co/api/v2/oauth/pin
ANILIST_USERNAME=
ANILIST_JWT=

DISCORD_CLIENT=your-discord-client-id
```

---

<a id="how-it-works"></a>
## How It Works

```mermaid
flowchart LR
  VLC["VLC Media Player (Lua HTTP)"] --> Multi["MultiMediaPlayerAdapter"]
  EXT["Chrome Extension (Built-in + Custom Sites)"] --> Web["WebMediaPlayerAdapter (:47392)"]
  Web --> Multi
  Multi --> Orch["SyncOrchestrator"]
  Orch --> Parser["AnimeTitleParser"]
  Parser --> Resolver["MediaResolverService (3-Tier + TTL Cache)"]
  Resolver --> SyncUC["SyncProgressUseCase"]
  Resolver --> PresenceUC["BuildPresenceUseCase"]
  SyncUC --> AniList["AniList GraphQL API (RateLimitManager)"]
  PresenceUC --> Discord["DiscordPresenceAdapter (RPC)"]
  Orch --> UI["Electron IPC + React Dashboard"]
```

### Key Resolution & Sync Rules
- **Minimum Sync Duration**: Videos shorter than `60` seconds are ignored for auto-sync (`MIN_SYNC_DURATION_SECONDS`).
- **`COMPLETED` Status Guard**: Entries already marked `COMPLETED` on AniList are skipped with an informative message rather than overwritten — switch the anime's AniList status to `REPEATING` to re-track it.
- **`REPEATING` Date Updates**: Watching with `REPEATING` resets/updates `startedAt` at episode 1 (or when not yet set for the current rewatch) and overwrites `completedAt` when finished.

---

<a id="troubleshooting"></a>
## Troubleshooting

<details>
<summary><strong>VLC status shows Offline or fails Test Connection</strong></summary>

- Confirm VLC is open, **Interface > Main interfaces > Web** is enabled, and you restarted VLC after saving Lua HTTP preferences.
- Ensure the **Host** (`127.0.0.1`), **Port** (`8080`), and **HTTP Password** in **Settings** match VLC exactly.

</details>

<details>
<summary><strong>Chrome Extension is not updating the Desktop Dashboard</strong></summary>

- Make sure the **Desktop Port** in the Chrome Extension popup matches **Web Extension Server Port** in Desktop Settings (default `47392`).
- For **Custom Sites**, verify you granted the host permission prompt when adding the domain, and reload the streaming tab after adding it.
- Note: Web sync snapshots expire automatically after 15 seconds (`WEB_STALE_TIMEOUT_MS`) once playback stops or tabs close.

</details>

<details>
<summary><strong>Playback is detected, but AniList progress says Skipped</strong></summary>

- If an anime is already marked `COMPLETED` on AniList, **AniList VLC Sync** intentionally protects that entry. Change its status to **Repeating** (`REPEATING`) on AniList if you are rewatching it.
- Also confirm your progress isn't already equal to or ahead of the detected episode (unless forcing or rewatching under `REPEATING`).

</details>

<details>
<summary><strong>Discord Rich Presence does not appear</strong></summary>

- Make sure the **Discord Desktop App** is running on the same machine (Discord web browser tabs cannot receive local RPC IPC).
- In Discord **User Settings > Activity Privacy**, ensure sharing your activity status is enabled.
- Verify **Enable Discord Rich Presence** is checked and your **Discord Application Client ID** is saved in Settings.

</details>

<details>
<summary><strong>Where can I find diagnostic logs?</strong></summary>

Check `~/.anilist-vlc/logs/combined.log` and `~/.anilist-vlc/logs/error.log` (on Windows: `%USERPROFILE%\.anilist-vlc\logs\`).

</details>

---

<a id="development"></a>
## Development

### Prerequisites
- **Node.js `>= 22.23.5`** (Node 26 Active LTS recommended)

### Tech Stack
| Layer | Technologies |
| --- | --- |
| **Desktop & Core** | Electron 45, TypeScript 5.5, Node.js, Winston 3 |
| **Frontend UI** | React 19, Vite 8, TypeScript, Lucide React, `oxlint` |
| **Integrations** | AniList GraphQL API, `@xhayper/discord-rpc`, VLC Lua HTTP API |
| **Browser Extension** | Chrome Manifest V3 (`extensions/chrome/`) |
| **Tests** | Node built-in test runner (`node --test`) |

### Project Structure
```text
anilist-vlc/
├── assets/                   # App icon & dashboard preview image
├── extensions/chrome/        # Manifest V3 Chrome Extension
│   ├── content/              # bilibili.js, crunchyroll.js, youtube.js, disneyplus.js, customSite.js, iframePlayer.js
│   ├── popup/                # Extension popup UI & custom-site manager
│   ├── shared/               # hostUtils.js & syncClient.js
│   ├── background.js         # MV3 service worker & dynamic script registration
│   └── manifest.json
├── scripts/
│   └── pack-extension.cjs    # Packages extensions/chrome into release/AniList-Web-Sync-<version>.zip
├── src/
│   ├── domain/               # Pure entities (DiscordActivity) & ports (IAnimeClient, IMediaPlayerAdapter, IPresenceService, ...)
│   ├── application/          # MediaResolverService, TitleTranslatorService, SyncProgressUseCase, BuildPresenceUseCase
│   ├── infrastructure/       # AniListClient, AniListAuthService, AnimeTitleParser, DiscordPresenceAdapter, VlcPlayerAdapter, WebMediaPlayerAdapter, ConfigStore, RateLimitManager, TtlCache
│   ├── presentation/         # SyncOrchestrator, Electron main & preload IPC bridge
│   ├── main/                 # bootstrap.ts & ServiceManager.ts
│   └── shared/               # constants.ts, formatters.ts, types.ts
├── ui/src/                   # React + Vite desktop dashboard, settings, login modal & shared components
├── tests/                    # Node test suite (tests/core.test.cjs)
└── package.json
```

### Commands

```bash
# 1. Clone the repository
git clone https://github.com/tomi-prastiyo/anilist-vlc.git
cd anilist-vlc

# 2. Install root and UI dependencies
npm install
npm install --prefix ui

# 3. Run in development mode (Vite dev server + Electron)
npm run electron:dev

# 4. Run UI linter and unit/integration test suite
npm run lint --prefix ui
npm run test

# 5. Build production Windows installer (.exe) and Chrome Extension (.zip)
npm run electron:build
npm run build:extension
```

---

<a id="license"></a>
## License

This project is licensed under the **ISC License** — see [`package.json`](package.json) for details.
