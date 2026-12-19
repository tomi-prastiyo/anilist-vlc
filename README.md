<div align="center">
  <img src="assets/icon.png" width="128" alt="AniList VLC Sync Logo" />
  <h1>AniList VLC Sync</h1>
  <p><strong>Automatically track your anime playback across desktop video players (VLC, MPC-HC/BE, mpv, PotPlayer, Windows Native Players) and web streaming sites, manage your AniList Library, sync accurate live timestamps to Discord Rich Presence — powered by Rust &amp; Tauri v2.</strong></p>

  <p>
    <img src="https://img.shields.io/badge/version-v2.1.0-3b6d94?style=for-the-badge" alt="Version v2.1.0" />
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

**AniList VLC Sync** is an ultra-lightweight Rust & Tauri v2 desktop companion paired with a Manifest V3 Chrome Extension (`AniList-Web-Sync-2.1.0.zip`) for anime viewers who watch locally on **Windows video players** or stream across **built-in & custom web sites**. It runs silently in the system tray (destroying the WebView window on close so idle memory drops to a few megabytes), keeps playback timestamps tightly synchronized in both the app and Discord Rich Presence, includes a built-in **Library** manager, **Fix Match** overrides with Episode Offset, one-click **Undo**, and features a calm **Quiet Library** interface with an optional **Hiyori Shiina Theme** toggle.

<div align="center">
  <img src="assets/dashboard_preview.png" alt="AniList VLC Sync v2.1.0 Dashboard Preview" width="840" />
</div>

---

<a id="features"></a>
## Key Features

### Multi-Player Desktop & Web Tracking
- **VLC Media Player Integration**: Polls VLC's Lua HTTP Web Interface directly over localhost with adaptive offline backoff, shared HTTP keep-alive pooling, and a one-click **Test Connection** tool in Settings.
- **MPC-HC / MPC-BE Support**: Connects directly to the MPC Web Interface (`127.0.0.1:13579` by default) for accurate filename, duration, and pause/seek state.
- **mpv Support**: Reads live playback status via mpv's JSON IPC pipe (`\\.\pipe\mpvsocket` on Windows, `/tmp/mpvsocket` on Unix).
- **PotPlayer & Windows Native Players**: Detects **PotPlayer** via native Win32 IPC (`WM_USER` position & total duration), plus **Windows Media Player**, **Movies & TV**, **Kodi**, **Jellyfin**, **Plex**, **Screenbox**, **KMPlayer**, **GOM Player**, **SMPlayer**, **Haruna**, and **BS.Player** via Windows SMTC timeline extrapolation and Win32 window-title fallback.
- **Built-in Web Browser Support**: Tracks **Crunchyroll**, **Bilibili** (including localized, alternate & native title resolution), **YouTube (Muse Asia / Ani-One)**, and **Disney+ / Hotstar** via `AniList-Web-Sync-2.1.0.zip`.
- **Custom Streaming Sites & Embedded Iframe Players**: Add any domain from the extension popup using Chrome `optional_host_permissions`, including live open-tab injection, an **Embedded Iframe Players** toggle for sites like `animepahe.ch` / `animepahe.pw`, and a popup iframe notice banner.
- **Automatic Source Switching**: Seamlessly prioritizes active playback across all desktop players and browser tabs via `MultiMediaPlayerAdapter`.

### Accurate Live Playback Timing Sync
- **Native PotPlayer Duration & State**: Reads accurate total duration (`0x5002`) and detects `Active`, `Stopped`, and `Unavailable` states cleanly.
- **Live SMTC Clock Extrapolation**: Uses `LastUpdatedTime` + `PlaybackRate` so Windows SMTC players tick continuously instead of freezing.
- **Web HLS/DASH Clock Normalization**: Normalizes HLS `seekable.start(0)` PTS offsets, supports player UI clock overrides, sends a responsive `2s` heartbeat, and forwards `playbackRate` from both main pages and embedded iframes.
- **Tighter App & Discord Alignment**: Compensates AniList resolve latency, ticks a smooth `1s` local clock in the Dashboard, and tightens Discord Rich Presence seek-drift resyncing to **`3` seconds** with aligned `end_timestamp`.

### AniList Library, Fix Match & Sync Controls
- **Built-in Library Tab**: Browse your **Watching**, **Planning**, **Completed**, **Paused**, **Dropped**, and **Repeating** lists directly inside the app with **+1 Ep**, next-airing countdowns, and a **Quick Rating Modal** (plus an automatic completion rating prompt).
- **Fix Match & Episode Offset**: Search AniList manually from the Now Playing card, set an **Episode Offset** (`-2000` to `+2000`), and optionally save persistent **Custom Title Mappings** (`~/.anilist-vlc/mappings.json`).
- **Pause Auto-Sync & One-Click Undo**: Pause/resume auto-syncing anytime and revert accidental updates right from **Recent Sync Activity** (`~/.anilist-vlc/history.json`).
- **Smart 3-Tier Title Resolution**: Prioritizes **Tier 1** (`CURRENT` / `REPEATING` / `PLANNING`), **Tier 2** (`COMPLETED` / `PAUSED`), and **Tier 3** (full AniList search with `RELEASING` boosts for remakes), backed by persistent disk cache, short-TTL negative cache, singleflight deduplication, and aliased batch GraphQL queries.
- **Movie, OVA & Date Protection**: Duration-aware Movie vs. TV disambiguation, automatic Episode `1` defaults for movies, OVA false-match guards, `COMPLETED` protection, and automatic `startedAt` / `completedAt` updates (including rewatches under `REPEATING`).
- **Rate Limit Guardrails**: Respects AniList's **90 requests/minute** quota with serialized queuing, retry handling, and a live quota bar in the Dashboard.

### Discord Rich Presence
- **Native Rust Discord IPC**: Connects directly via Windows Named Pipe / Unix Domain Socket without bloated runtime dependencies.
- **Clean Watching Status**: Publishes `ActivityType.Watching` (`type: 3`) with `status_display_type: 2` so your anime title appears directly in Discord live status views.
- **Rich Episode & Movie Formatting**: Shows `Ep X of Y · ★ Score`, `Movie · ★ Score`, paused state timestamps, platform attribution (`Watching on PotPlayer` / `VLC` / `AnimePahe` / etc.), and **View Anime** / **AniList Profile** buttons.

### Natural "Quiet Library" UI & Optional Hiyori Shiina Theme
- **Light, Dark & System Modes**: Natural paper-slate palette designed for calm readability across both desktop UI and the Chrome extension popup.
- **Optional Hiyori Shiina Theme Toggle**: Enable or disable Hiyori Shiina illustrations, banners, and petals anytime in **Settings → Appearance** or the Chrome extension popup.
- **Custom Backdrops & Controls**: Choose from official Hiyori Shiina backdrops or upload your own image, adjust opacity, and configure Windows Startup autostart, **Start minimized to tray**, and **Sync notifications**.
- **Lazy Destroy-on-Close Tray & 1-Click OAuth**: Closing the dashboard destroys WebView2 while the pure Rust daemon stays alive at minimal RAM; sign in via AniList Implicit Grant (`response_type=token`) with automatic localhost callback — no Client Secret required.

---

<a id="supported-sources"></a>
## Supported Sources

| Source | Method | Capabilities & Notes |
| --- | --- | --- |
| **VLC Media Player** | Lua HTTP (`127.0.0.1:8080`) | Filename & metadata parsing, seek/pause state, adaptive backoff, Test Connection |
| **MPC-HC / MPC-BE** | Web Interface (`127.0.0.1:13579`) | Live position, duration, pause & filename tracking |
| **mpv** | JSON IPC (`\\.\pipe\mpvsocket` / `/tmp/mpvsocket`) | Accurate media title, seek, pause & duration over IPC |
| **PotPlayer** | Win32 IPC (`WM_USER`) | Native position, total duration (`0x5002`) & active/stopped detection |
| **Windows Native Players** | Windows SMTC + Win32 Fallback | Media Player, Movies & TV, Kodi, Jellyfin, Plex, Screenbox, KMPlayer, GOM Player, SMPlayer, Haruna, BS.Player |
| **Crunchyroll** | Chrome Extension (Built-in) | Automatic series & episode detection (`content/crunchyroll.js`) |
| **Bilibili** | Chrome Extension (Built-in) | Season ID, localized, alternate & native title extraction (`content/bilibili.js`) |
| **YouTube** | Chrome Extension (Built-in) | Tracks anime channels such as Muse Asia & Ani-One (`content/youtube.js`) |
| **Disney+ / Hotstar** | Chrome Extension (Built-in) | Shadow DOM video detection, Shaka/DASH seekable handling (`content/disneyplus.js`) |
| **Custom Sites (+ Iframe)** | Chrome Extension (Dynamic) | Add any domain (e.g. `animepahe.ch`, `animepahe.pw`); supports embedded `<iframe>` players & live open-tab injection |

---

<a id="installation"></a>
## Installation

### 1. Install the Desktop App
1. Go to the [Releases](../../releases) page on GitHub.
2. Download the Windows NSIS installer (`AniList VLC Sync_2.1.0_x64-setup.exe`).
3. Run the installer and launch **AniList VLC Sync**.

### 2. Configure Playback Trackers

#### Option A: VLC Media Player
1. Open **VLC Media Player** and go to **Tools > Preferences** (`Ctrl + P`).
2. Under **Show settings** (bottom left), select **All**.
3. Navigate to **Interface > Main interfaces** and check **Web**.
4. Expand **Main interfaces**, select **Lua**, and under **Lua HTTP** enter a **Password** (for example `1234`).
5. Click **Save** and restart VLC completely.
6. In **AniList VLC Sync > Settings**, confirm **Host** (`127.0.0.1`), **HTTP Port** (`8080`), enter the same **HTTP Password**, click **Test Connection**, and then **Save Changes**.

#### Option B: Other Desktop Video Players
- **PotPlayer & Windows Native Players (Media Player, Movies & TV, Kodi, Jellyfin, Plex, KMPlayer, GOM, etc.)**: Enabled by default in **Settings → Other Video Players** — works out of the box with no extra player plugins required.
- **MPC-HC / MPC-BE**: Enable **Options → Player → Web Interface → Listen on port** (`13579`), then turn on **MPC-HC / MPC-BE Web Interface** in **Settings**.
- **mpv**: Add `input-ipc-server=\\.\pipe\mpvsocket` (Windows) or `input-ipc-server=/tmp/mpvsocket` (Linux/macOS) to `mpv.conf`, then enable **mpv JSON IPC** in **Settings**.

#### Option C: Chrome Extension (`AniList-Web-Sync-2.1.0.zip`)
1. Download `AniList-Web-Sync-2.1.0.zip` from [Releases](../../releases).
2. Extract the archive into a permanent folder (do not delete this folder after loading).
3. Open Chrome (or Edge / Brave) and go to `chrome://extensions/`.
4. Toggle **Developer mode** ON in the top-right corner.
5. Click **Load unpacked** and select the extracted extension folder.
6. Start watching on **Crunchyroll**, **Bilibili**, **YouTube (Muse Asia / Ani-One)**, or **Disney+ / Hotstar** — playback will automatically appear on the desktop Dashboard.

> **Adding Custom Streaming Sites (including AnimePahe / Iframe Players)**
> 1. Click the **AniList Web Sync** extension icon while on your streaming site.
> 2. Confirm the **Desktop Port** matches your app setting (`47392` by default).
> 3. Under **Custom Sites**, enter the domain (for example `animepahe.ch`) and click **Add**, then approve Chrome's host permission prompt.
> 4. For sites using embedded video players inside an `<iframe>` (such as AnimePahe), turn on **Embedded Iframe Players** in the popup and refresh the tab once.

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
| **Appearance / Hiyori Theme** | `Enabled` | Light / Dark / System + Toggle | Controls color mode, backdrop artwork, opacity, petals, and optional Hiyori theme |
| **Launch on Windows Startup** | `Disabled` | Boolean | Starts AniList VLC Sync minimized to tray on login |
| **Start Minimized to Tray** | `Disabled` | Boolean | Launches directly in the system tray |
| **Sync Notifications** | `Enabled` | Boolean | Shows a Windows toast notification when an episode syncs |
| **VLC Host / Port / Password** | `127.0.0.1:8080` | Host / `1 – 65535` | Credentials matching VLC Lua HTTP settings |
| **Windows Native Players** | `Enabled` | Boolean | Enables PotPlayer IPC, Windows SMTC, and Win32 title fallback |
| **MPC-HC / MPC-BE Web UI** | `127.0.0.1:13579` | Boolean + Host / Port | Connects to MPC-HC/MPC-BE HTTP interface |
| **mpv JSON IPC Path** | `\\.\pipe\mpvsocket` | Boolean + Pipe/Socket Path | Connects to mpv IPC socket (`/tmp/mpvsocket` on Unix) |
| **Auto-Sync Threshold (%)** | `80` | `10 – 100` | Playback percentage required to auto-sync |
| **Polling Interval (seconds)** | `5` (`5000 ms`) | `2 – 60` (`2000 – 60000 ms`) | How frequently desktop players are polled |
| **Web Extension Server Port** | `47392` | `1 – 65535` | Local HTTP port listening for Chrome Extension payloads |
| **Discord Rich Presence** | `Enabled` | Boolean + Client ID | Displays live anime status via local Discord desktop IPC |

### Local Storage & Logs
- **Configuration file**: `~/.anilist-vlc/config.json` (in-memory cached, atomic writes)
- **Persistent API cache**: `~/.anilist-vlc/cache.json` (user list & resolved media TTL cache)
- **Custom Title Mappings**: `~/.anilist-vlc/mappings.json` (saved Fix Match overrides & episode offsets)
- **Sync History**: `~/.anilist-vlc/history.json` (recent sync entries powering one-click Undo)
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
  MPC["MPC-HC/BE · mpv · PotPlayer · SMTC"] --> Multi
  EXT["Chrome Extension (Built-in + Custom / Iframe)"] --> Web["WebMediaPlayerAdapter (Axum :47392)"]
  Web --> Multi
  Multi --> Orch["SyncOrchestrator (tokio::select!)"]
  Orch --> Parser["AnimeTitleParser"]
  Parser --> Resolver["MediaResolverService (3-Tier + Disk/Negative Cache)"]
  Resolver --> SyncUC["SyncProgressUseCase"]
  Resolver --> PresenceUC["BuildPresenceUseCase"]
  SyncUC --> AniList["AniList GraphQL API (RateLimitManager)"]
  PresenceUC --> Discord["DiscordPresenceAdapter (Native IPC)"]
  Orch --> UI["Tauri v2 IPC + React Dashboard & Library"]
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
<summary><strong>Custom site (e.g. AnimePahe) is not detected by the Chrome Extension</strong></summary>

- Verify you added the domain under **Custom Sites** and accepted Chrome's host permission prompt.
- If the site embeds its video inside an `<iframe>` player, enable **Embedded Iframe Players** in the extension popup and reload the tab.
- Make sure the **Desktop Port** in the popup matches **Web Extension Server Port** in Desktop Settings (`47392`).

</details>

<details>
<summary><strong>Playback timestamp in the app or Discord is slightly out of sync</strong></summary>

- Confirm you are running **v2.1.0** of both the desktop app and the Chrome Extension (`AniList-Web-Sync-2.1.0.zip`).
- Reload the streaming tab after updating the extension so the updated `2s` heartbeat and HLS PTS normalization scripts attach properly.

</details>

<details>
<summary><strong>Detected anime is wrong or episode numbering is off</strong></summary>

- Click **Fix Match** on the Now Playing card to search AniList manually, set an **Episode Offset** if needed, and check **Remember mapping** to save it permanently under **Settings → Custom Title Mappings**.

</details>

<details>
<summary><strong>Playback is detected, but AniList progress says Skipped</strong></summary>

- If an anime is already marked `COMPLETED` on AniList, **AniList VLC Sync** intentionally protects that entry. Change its status to **Repeating** (`REPEATING`) on AniList if you are rewatching it.
- Also confirm your progress isn't already equal to or ahead of the detected episode.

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
| **Core Engine** | Rust, Tokio, Axum, Reqwest (`rustls-tls`), `windows` crate (SMTC + Win32 IPC), Native Discord IPC, `tracing` |
| **Desktop Shell** | Tauri v2 (Single Instance, System Tray, Lazy Destroy-on-Close Window) |
| **Frontend UI** | React 19, Vite 8, TypeScript, Lucide React, `oxlint`, `@tauri-apps/api` |
| **Browser Extension** | Chrome Manifest V3 (`extensions/chrome/`) |
| **Tests** | `cargo test --workspace` + Node built-in test runner (`node --test`) |

### Project Structure
```text
anilist-vlc/
├── Cargo.toml                # Cargo workspace definition (v2.1.0)
├── assets/                   # App icon & dashboard preview image
├── crates/core/              # Pure Rust domain, player adapters, resolver & orchestrator crate
├── src-tauri/                # Thin Tauri v2 shell, system tray & IPC commands
├── extensions/chrome/        # Manifest V3 Chrome Extension (v2.1.0)
├── scripts/                  # Extension packaging script
├── ui/src/                   # React + Vite desktop UI (Dashboard, Library, Settings)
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
