import { useEffect, useState } from 'react';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { Copy, Minus, Square, X } from 'lucide-react';
import appLogo from '../../assets/app-logo.png';
import { isDesktopRuntime } from '../../services/desktopClient';
import type { NowPlayingState } from '../../shared';

interface TitleBarProps {
  appName: string;
  nowPlaying: NowPlayingState | null;
  autoSyncPaused: boolean;
  hiyoriThemeEnabled: boolean;
}

export function TitleBar({
  appName,
  nowPlaying,
  autoSyncPaused,
  hiyoriThemeEnabled,
}: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);
  const desktop = isDesktopRuntime();

  useEffect(() => {
    if (!desktop) return;
    const win = getCurrentWindow();
    let active = true;
    void win
      .isMaximized()
      .then((value) => {
        if (active) setMaximized(value);
      })
      .catch(() => {});

    let unlistenFn: (() => void) | undefined;
    void win
      .onResized(() => {
        void win
          .isMaximized()
          .then((value) => {
            if (active) setMaximized(value);
          })
          .catch(() => {});
      })
      .then((unlisten) => {
        if (active) {
          unlistenFn = unlisten;
        } else {
          unlisten();
        }
      });

    return () => {
      active = false;
      unlistenFn?.();
    };
  }, [desktop]);

  const statusText = nowPlaying
    ? `${nowPlaying.media?.title || nowPlaying.parsedTitle}${nowPlaying.episode !== null ? ` · Ep ${nowPlaying.episode}` : ''}`
    : autoSyncPaused
      ? 'Auto-Sync Paused'
      : hiyoriThemeEnabled
        ? 'Ready in library'
        : 'Ready';

  const handleMinimize = () => {
    if (!desktop) return;
    void getCurrentWindow().minimize();
  };

  const handleToggleMaximize = () => {
    if (!desktop) return;
    void getCurrentWindow().toggleMaximize();
  };

  const handleCloseToTray = () => {
    if (!desktop) return;
    void getCurrentWindow().close();
  };

  return (
    <div className="titlebar">
      <div className="titlebar-drag" data-tauri-drag-region>
        <img
          src={appLogo}
          alt=""
          className="titlebar-icon"
          data-tauri-drag-region
        />
        <span className="titlebar-name" data-tauri-drag-region>
          {appName}
        </span>
        <span
          className={`titlebar-status ${autoSyncPaused ? 'paused' : nowPlaying ? 'active' : ''}`}
          data-tauri-drag-region
          title={statusText}
        >
          {statusText}
        </span>
      </div>

      {desktop && (
        <div className="titlebar-controls">
          <button
            type="button"
            className="titlebar-btn"
            onClick={handleMinimize}
            title="Minimize"
            aria-label="Minimize"
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="titlebar-btn"
            onClick={handleToggleMaximize}
            title={maximized ? 'Restore' : 'Maximize'}
            aria-label={maximized ? 'Restore' : 'Maximize'}
          >
            {maximized ? <Copy size={12} /> : <Square size={12} />}
          </button>
          <button
            type="button"
            className="titlebar-btn titlebar-btn--close"
            onClick={handleCloseToTray}
            title="Close to Tray"
            aria-label="Close to Tray"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
