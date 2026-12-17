<div align="center">
  <img src="assets/icon.png" width="128" alt="AniList VLC Sync Logo" />
  <h1>AniList VLC Sync</h1>
  <p><strong>Automatically track your anime playback across VLC Media Player and web streaming platforms, sync episodes &amp; watch dates to AniList, and showcase live status on Discord Rich Presence — powered by Rust &amp; Tauri v2.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/version-v2.0.0-3b82f6?style=for-the-badge" alt="Version v2.0.0" />
    <img src="https://img.shields.io/badge/rust-1.x-orange?style=for-the-badge&logo=rust&logoColor=white" alt="Rust" />
    <img src="https://img.shields.io/badge/tauri-v2-24c8db?style=for-the-badge&logo=tauri&logoColor=white" alt="Tauri v2" />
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

**AniList VLC Sync** is an ultra-lightweight Rust & Tauri v2 desktop companion paired with a Manifest V3 Chrome Extension for anime viewers who watch locally in **VLC Media Player** or stream online across multiple websites. It runs silently in the system tray (destroying the WebView window on close so idle memory drops to a few megabytes), resolves titles accurately against your AniList library, updates episode progress and watch dates once playback crosses your configured threshold, and keeps your Discord profile updated in real time.

<div align="center">
  <img src="assets/dashboard_preview.png" alt="AniList VLC Sync Dashboard Preview" width="840" />
</div>

---

<a id="features"></a>
## Key Features

### Multi-Source Playback Tracking
- **VLC Media Player Integration**: Polls VLC's Lua HTTP Web Interface directly over localhost with adaptive offline backoff, shared HTTP keep-alive pooling, and a one-click **Test Connection** tool in Settings.
- **Built-in Web Browser Support**: Tracks **Crunchyroll**, **Bilibili**, **YouTube (Muse Asia / Ani-One)**, and **Disney+ / Hotstar** natively via `AniList-Web-Sync-2.0.0.zip`.
- **Custom Streaming Sites**: Add any streaming domain directly from the extension popup using Chrome `optional_host_permissions`, including iframe-embedded video players.
- **Automatic Source Switching**: Seamlessly prioritizes active playback between VLC and browser tabs via `MultiMediaPlayerAdapter` without manual toggling.

### Smart Title Parsing & 3-Tier AniList Resolution
- **Clean Metadata Extraction**: Strips release groups, codecs, resolution tags, seasons, and release years while preserving episode hints and remake years via `AnimeTitleParser`.
- **3-Tier Matching Priority**: Prioritizes your **Tier 1** (`CURRENT` / `REPEATING` / `PLANNING`) list, falls back to **Tier 2** (`COMPLETED` / `PAUSED`), and searches the full AniList catalog (**Tier 3**) with `RELEASING` boosts for ongoing remakes.
- **API-Efficient Resolution**: Uses persistent disk caching (`~/.anilist-vlc/cache.json`), short-TTL negative lookup caching for non-anime files, singleflight request deduplication, and aliased batch GraphQL search queries (`1` HTTP call for multiple fallback queries).
- **Duration-Aware Movie vs. TV Disambiguation**: Distinguishes Movies from TV series using video duration without misclassifying 1-hour TV premieres.
- **OVA & Status Protection**: Prevents false matches against OVA side entries when watching a main TV series and avoids unintended downgrades on `COMPLETED` entries.
- **Translation Fallback**: Uses a lightweight title translation fallback when romanized/localized titles fail initial search lookup.

### Reliable AniList Auto-Sync & Date Tracking
- **Configurable Threshold**: Automatically syncs once playback passes your threshold percentage (**10%–100%**, default **80%**) for videos at least 60 seconds long.
- **One-Click Manual Sync**: Trigger updates immediately from the Dashboard using **Sync Now**.
- **Movie Support**: Automatically defaults `MOVIE` and single-episode entries without parsed episode numbers to **Episode `1`**.
- **Automatic Watch Dates**: Sets AniList `startedAt` and `completedAt` dates automatically — and cleanly overwrites watch dates when rewatching under `REPEATING`.
- **Rate Limit Guardrails**: Respects AniList's **90 requests/minute** quota with serialized queuing, retry handling, and a live **AniList API Quota** progress bar in the Dashboard.

### Discord Rich Presence
- **Native Rust Discord IPC**: Connects directly via Windows Named Pipe / Unix Domain Socket without bloated runtime dependencies.
- **Clean Watching Status**: Publishes an `ActivityType.Watching` (`type: 3`) status with `status_display_type: 2` so your anime title appears directly in Discord live status views.
- **Rich Episode & Movie Formatting**:
  - Playing series: `Ep X of Y · ★ Score` (or `Ep X · ★ Score`)
  - Playing movie: `Movie · ★ Score`
  - Paused state: `⏸ Ep X · Paused (MM:SS / MM:SS)` or `⏸ Movie · Paused (MM:SS / MM:SS)`
- **Platform Attribution & Quick Links**: Shows `Watching on VLC` / `Watching on Disney+` (etc.) alongside your AniList handle, drift-checked playback timestamps, and **View Anime** / **AniList Profile** URL buttons.

### Lightweight Desktop Experience
- **Lazy Destroy-on-Close Tray**: Closing the dashboard destroys the WebView2 window while keeping the pure Rust background daemon and system tray alive at minimal RAM usage.
- **Granular Hot-Reload**: Saving settings only reconfigures changed subsystems (`vlc`, `discord`, `web_port`, `sync`) without dropping active connections or wiping sync history.
- **Single-Instance & One-Click OAuth Login**: Prevents duplicate desktop instances and signs in via AniList Implicit Grant (`response_type=token`) with automatic localhost callback — no Client Secret required — automatically fetching your AniList username, user ID, and avatar.

---

<a id="supported-sources"></a>
## Supported Sources

| Source | Method | Capabilities & Notes |
| --- | --- | --- |
| **VLC Media Player** | Lua HTTP (`127.0.0.1:8080`) | Filename & metadata parsing, accurate seek/pause state, adaptive offline backoff, Test Connection button |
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
2. Download the Windows NSIS installer (`AniList VLC Sync_2.0.0_x64-setup.exe`).
3. Run the installer and launch **AniList VLC Sync**.

### 2. Configure Playback Trackers

#### Option A: VLC Media Player
1. Open **VLC Media Player** and go to **Tools > Preferences** (or press `Ctrl + P`).
2. Under **Show settings** (bottom left), select **All**.
3. Navigate to **Interface > Main interfaces** and check **Web**.
4. Expand **Main interfaces**, select **Lua**, and under **Lua HTTP** enter a **Password** (for example `1234`).
5. Click **Save** and restart VLC completely.
6. In **AniList VLC Sync > Settings**, confirm **Host** (`127.0.0.1`), **HTTP Port** (`8080`), enter the same **HTTP Password**, click **Test Connection**, and then **Save Changes**.

#### Option B: Chrome Extension (`AniList-Web-Sync-2.0.0.zip`)
1. Download `AniList-Web-Sync-2.0.0.zip` from [Releases](../../releases).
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
1. Make sure your AniList Developer App Redirect URL (`https://anilist.co/settings/developer`) is set to `http://127.0.0.1:47392/auth/callback` (using the pre-filled public Client ID `60403` or your own Client ID in Settings).
2. On the **Sign In** screen (or **Dashboard → Sign In**), click **Sign In with AniList** and click **Authorize** in your browser — the app signs in automatically. *(You can also expand the manual token fallback if using `https://anilist.co/api/v2/oauth/pin`.)*
3. *(Optional)* In **Settings → Discord Rich Presence**, toggle **Enable Discord Rich Presence** ON, enter your **Discord Application Client ID**, and click **Save Changes**.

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
- **Configuration file**: `~/.anilist-vlc/config.json` (in-memory cached, atomic writes via temporary file rename)
- **Persistent API cache**: `~/.anilist-vlc/cache.json` (user list & resolved media TTL cache)
- **Logs directory**: `~/.anilist-vlc/logs/` (daily rolling logs)

### Optional `.env` Fallback Variables
For development or headless overrides (see [`.env.example`](.env.example)), `ConfigStore` also reads environment variables via `dotenvy`:

```dotenv
VLC_HOST=127.0.0.1
VLC_PORT=8080
VLC_PW=your-vlc-password

ANILIST_CLIENT_ID=60403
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
  EXT["Chrome Extension (Built-in + Custom Sites)"] --> Web["WebMediaPlayerAdapter (Axum :47392)"]
  Web --> Multi
  Multi --> Orch["SyncOrchestrator (tokio::select!)"]
  Orch --> Parser["AnimeTitleParser"]
  Parser --> Resolver["MediaResolverService (3-Tier + Disk/Negative Cache)"]
  Resolver --> SyncUC["SyncProgressUseCase"]
  Resolver --> PresenceUC["BuildPresenceUseCase"]
  SyncUC --> AniList["AniList GraphQL API (RateLimitManager)"]
  PresenceUC --> Discord["DiscordPresenceAdapter (Native IPC)"]
  Orch --> UI["Tauri v2 IPC + React Dashboard"]
```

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
- Note: Web sync snapshots expire automatically after 15 seconds once playback stops or tabs close.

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

Check `~/.anilist-vlc/logs/` (on Windows: `%USERPROFILE%\.anilist-vlc\logs\`).

</details>

---

<a id="development"></a>
## Development

### Prerequisites
- **Rust (`rustup` / `cargo` stable MSVC)**
- **Node.js `>= 22.23.5`** (for React UI & Chrome Extension build/tests)
- **Windows WebView2 Runtime** (pre-installed on Windows 10/11)

### Tech Stack
| Layer | Technologies |
| --- | --- |
| **Core Engine** | Rust, Tokio, Axum, Reqwest (`rustls-tls`), Native Discord IPC, `tracing` |
| **Desktop Shell** | Tauri v2 (Single Instance, System Tray, Lazy Destroy-on-Close Window) |
| **Frontend UI** | React 19, Vite 8, TypeScript, Lucide React, `oxlint`, `@tauri-apps/api` |
| **Browser Extension** | Chrome Manifest V3 (`extensions/chrome/`) |
| **Tests** | `cargo test --workspace` + Node built-in test runner (`node --test`) |

### Project Structure
```text
anilist-vlc/
├── Cargo.toml                # Cargo workspace definition
├── assets/                   # App icon & dashboard preview image
├── crates/core/              # Pure Rust domain, application, infrastructure & orchestrator crate
├── src-tauri/                # Thin Tauri v2 shell, system tray & IPC commands
├── extensions/chrome/        # Manifest V3 Chrome Extension
├── scripts/                  # Extension packaging script
├── ui/src/                   # React + Vite desktop UI
├── tests/                    # Chrome Extension test suite (tests/extension.test.cjs)
└── package.json
```

### Commands

```bash
# 1. Install root and UI dependencies
npm install
npm install --prefix ui

# 2. Run in development mode (Vite dev server + Tauri v2)
npm run dev

# 3. Run UI linter, Rust checks, and full test suite
npm run lint:ui
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
npm run test

# 4. Build production Windows installer (.exe) and Chrome Extension (.zip)
npm run build
npm run build:extension
```

---

<a id="license"></a>
## License

This project is licensed under the **ISC License** — see [`package.json`](package.json) for details.
