import { useEffect, useState, type CSSProperties } from 'react';
import {
  BookOpen,
  LayoutDashboard,
  LogOut,
  Moon,
  Settings,
  Sun,
} from 'lucide-react';
import {
  getHiyoriBackdrop,
  loadHiyoriVisualPrefs,
  resolveEffectiveTheme,
  saveHiyoriVisualPrefs,
  type HiyoriVisualPrefs,
} from './shared';
import { useAppMetadata } from './hooks/useAppMetadata';
import { useAppSnapshot } from './hooks/useAppSnapshot';
import { desktopClient, isDesktopRuntime } from './services/desktopClient';
import { AlertBanner } from './components/ui/AlertBanner';
import { Button } from './components/ui/Button';
import { TitleBar } from './components/ui/TitleBar';
import { LoginView } from './features/auth/LoginView';
import { DashboardView } from './features/dashboard/DashboardView';
import { LibraryView } from './features/library/LibraryView';
import { SettingsView } from './features/settings/SettingsView';

type ActiveView = 'dashboard' | 'library' | 'settings' | 'login';

export function App() {
  const metadata = useAppMetadata();
  const { snapshot, loading, refresh } = useAppSnapshot();
  const [view, setView] = useState<ActiveView>('dashboard');
  const [skippedLogin, setSkippedLogin] = useState(false);
  const [thresholdPercent, setThresholdPercent] = useState<number>(
    metadata.defaults.syncThresholdPercent,
  );
  const [visualPrefs, setVisualPrefs] = useState<HiyoriVisualPrefs>(() =>
    loadHiyoriVisualPrefs(),
  );
  const [effectiveTheme, setEffectiveTheme] = useState<'light' | 'dark'>(() =>
    resolveEffectiveTheme(loadHiyoriVisualPrefs().themeMode),
  );

  const activePreset = getHiyoriBackdrop(visualPrefs.backdropId);
  const useCustomBackdrop =
    visualPrefs.backdropId === 'custom' &&
    Boolean(visualPrefs.customBackdropDataUrl);
  const backdropSrc = useCustomBackdrop
    ? visualPrefs.customBackdropDataUrl!
    : activePreset.src;
  const backdropVariant = useCustomBackdrop ? 'custom' : activePreset.variant;

  const handleUpdateVisualPrefs = (patch: Partial<HiyoriVisualPrefs>) => {
    setVisualPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveHiyoriVisualPrefs(next);
      return next;
    });
  };

  useEffect(() => {
    const applyTheme = () => {
      const next = resolveEffectiveTheme(visualPrefs.themeMode);
      document.documentElement.dataset.theme = next;
      setEffectiveTheme(next);
    };
    applyTheme();
    if (visualPrefs.themeMode !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', applyTheme);
    return () => mq.removeEventListener('change', applyTheme);
  }, [visualPrefs.themeMode]);

  const handleToggleQuickTheme = () => {
    handleUpdateVisualPrefs({
      themeMode: effectiveTheme === 'dark' ? 'light' : 'dark',
    });
  };

  useEffect(() => {
    if (!isDesktopRuntime() || view === 'settings') return;
    void desktopClient
      .getConfig()
      .then((cfg) => setThresholdPercent(cfg.sync.thresholdPercent))
      .catch(() => {});
  }, [view]);

  const isAuthenticated = Boolean(snapshot?.health.anilist.authenticated);
  const profile = snapshot?.health.anilist.profile;
  const bridgeMissing = !isDesktopRuntime();

  const effectiveView: ActiveView =
    !loading && !isAuthenticated && !skippedLogin && view === 'dashboard'
      ? 'login'
      : view;

  useEffect(() => {
    if (isAuthenticated && view === 'login') {
      setSkippedLogin(false);
      setView('dashboard');
    }
  }, [isAuthenticated, view]);

  const handleAuthenticated = async () => {
    setSkippedLogin(false);
    await refresh();
    setView('dashboard');
  };

  const handleLogout = async () => {
    if (bridgeMissing) return;
    await desktopClient.logout();
    setSkippedLogin(false);
    await refresh();
    setView('login');
  };

  const rootStyle = {
    '--hiyori-backdrop-opacity': String(visualPrefs.backdropOpacity),
  } as CSSProperties;

  return (
    <div
      className="app-root"
      data-hiyori={visualPrefs.hiyoriThemeEnabled ? 'on' : 'off'}
      style={rootStyle}
    >
      <TitleBar
        appName={metadata.appName}
        nowPlaying={snapshot?.nowPlaying ?? null}
        autoSyncPaused={Boolean(snapshot?.autoSyncPaused)}
        hiyoriThemeEnabled={visualPrefs.hiyoriThemeEnabled}
      />

      {visualPrefs.hiyoriThemeEnabled && (
        <div className="hiyori-backdrop" aria-hidden="true">
          <img
            src={backdropSrc}
            alt=""
            className={`hiyori-backdrop-art hiyori-backdrop-art--${backdropVariant}`}
          />
          {visualPrefs.sakuraPetalsEnabled && (
            <>
              <span className="sakura-petal sakura-petal-1" />
              <span className="sakura-petal sakura-petal-2" />
              <span className="sakura-petal sakura-petal-3" />
              <span className="sakura-petal sakura-petal-4" />
              <span className="sakura-petal sakura-petal-5" />
              <span className="sakura-petal sakura-petal-6" />
            </>
          )}
        </div>
      )}

      <div className="app-shell">
        <nav className="workspace-nav" aria-label="Workspace navigation">
          <div className="nav-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={effectiveView === 'dashboard'}
              className={`nav-tab ${effectiveView === 'dashboard' ? 'active' : ''}`}
              onClick={() => {
                setSkippedLogin(true);
                setView('dashboard');
              }}
            >
              <LayoutDashboard size={15} />
              Dashboard
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveView === 'library'}
              className={`nav-tab ${effectiveView === 'library' ? 'active' : ''}`}
              onClick={() => setView('library')}
            >
              <BookOpen size={15} />
              Library
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveView === 'settings'}
              className={`nav-tab ${effectiveView === 'settings' ? 'active' : ''}`}
              onClick={() => setView('settings')}
            >
              <Settings size={15} />
              Settings
            </button>
          </div>

          <div className="header-controls">
            {profile && (
              <div className="user-pill">
                {profile.avatarUrl && (
                  <img
                    src={profile.avatarUrl}
                    alt={profile.username}
                    className="user-pill-avatar"
                  />
                )}
                <span>{profile.username}</span>
              </div>
            )}

            <button
              type="button"
              className="icon-toggle-btn"
              onClick={handleToggleQuickTheme}
              title={
                effectiveTheme === 'dark'
                  ? 'Switch to Light Mode'
                  : 'Switch to Dark Mode'
              }
              aria-label={
                effectiveTheme === 'dark'
                  ? 'Switch to Light Mode'
                  : 'Switch to Dark Mode'
              }
            >
              {effectiveTheme === 'dark' ? (
                <Sun size={15} />
              ) : (
                <Moon size={15} />
              )}
            </button>

            <Button
              variant="ghost"
              size="sm"
              icon={<LogOut size={14} />}
              onClick={() => desktopClient.quitApp()}
              title="Quit Application"
            >
              Quit
            </Button>
          </div>
        </nav>

      <main className="app-main">
        {bridgeMissing && (
          <AlertBanner
            tone="warning"
            message="Desktop IPC bridge not detected. Please launch the application via Tauri."
          />
        )}
        {effectiveView === 'login' ? (
          <LoginView
            metadata={metadata}
            hiyoriThemeEnabled={visualPrefs.hiyoriThemeEnabled}
            onAuthenticated={handleAuthenticated}
            onSkip={() => {
              setSkippedLogin(true);
              setView('dashboard');
            }}
          />
        ) : effectiveView === 'library' ? (
          <LibraryView
            authenticated={isAuthenticated}
            hiyoriThemeEnabled={visualPrefs.hiyoriThemeEnabled}
            onOpenLogin={() => setView('login')}
          />
        ) : effectiveView === 'settings' ? (
          <SettingsView
            metadata={metadata}
            visualPrefs={visualPrefs}
            onUpdateVisualPrefs={handleUpdateVisualPrefs}
          />
        ) : (
          <DashboardView
            snapshot={snapshot}
            metadata={metadata}
            thresholdPercent={thresholdPercent}
            hiyoriThemeEnabled={visualPrefs.hiyoriThemeEnabled}
            onSnapshotRefresh={refresh}
            onOpenLogin={() => setView('login')}
            onLogout={handleLogout}
          />
        )}
      </main>
      </div>
    </div>
  );
}

export default App;
