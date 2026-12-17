import { useEffect, useState } from 'react';
import { LayoutDashboard, LogOut, Settings } from 'lucide-react';
import {
  getHiyoriBackdrop,
  HIYORI_ASSETS,
  loadHiyoriBackdrop,
  saveHiyoriBackdrop,
  type HiyoriBackdropId,
} from './shared/hiyoriTheme';
import { useAppMetadata } from './hooks/useAppMetadata';
import { useAppSnapshot } from './hooks/useAppSnapshot';
import { desktopClient, isDesktopRuntime } from './services/desktopClient';
import { AlertBanner } from './components/ui/AlertBanner';
import { Button } from './components/ui/Button';
import { LoginView } from './features/auth/LoginView';
import { DashboardView } from './features/dashboard/DashboardView';
import { SettingsView } from './features/settings/SettingsView';

type ActiveView = 'dashboard' | 'settings' | 'login';

export function App() {
  const metadata = useAppMetadata();
  const { snapshot, loading, refresh } = useAppSnapshot();
  const [view, setView] = useState<ActiveView>('dashboard');
  const [skippedLogin, setSkippedLogin] = useState(false);
  const [backdropId, setBackdropId] = useState<HiyoriBackdropId>(() =>
    loadHiyoriBackdrop(),
  );

  const activeBackdrop = getHiyoriBackdrop(backdropId);

  const handleSelectBackdrop = (id: HiyoriBackdropId) => {
    setBackdropId(id);
    saveHiyoriBackdrop(id);
  };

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

  return (
    <div className="app-root">
      <div className="hiyori-backdrop" aria-hidden="true">
        <img
          src={activeBackdrop.src}
          alt=""
          className={`hiyori-backdrop-art hiyori-backdrop-art--${activeBackdrop.variant}`}
        />
        <span className="sakura-petal sakura-petal-1" />
        <span className="sakura-petal sakura-petal-2" />
        <span className="sakura-petal sakura-petal-3" />
        <span className="sakura-petal sakura-petal-4" />
        <span className="sakura-petal sakura-petal-5" />
        <span className="sakura-petal sakura-petal-6" />
      </div>

      <div className="app-shell">
        <header className="app-header">
          <div className="brand-title">
            <span className="brand-mark">
              <img
                src={HIYORI_ASSETS.sakura}
                alt="Hiyori Shiina"
                className="brand-avatar"
              />
            </span>
            <span>{metadata.appName}</span>
            <span className="theme-tag">Hiyori Edition</span>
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

          <nav className="nav-tabs" aria-label="Primary navigation">
            <button
              type="button"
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
              className={`nav-tab ${effectiveView === 'settings' ? 'active' : ''}`}
              onClick={() => setView('settings')}
            >
              <Settings size={15} />
              Settings
            </button>
          </nav>

          <Button
            variant="ghost"
            size="sm"
            icon={<LogOut size={15} />}
            onClick={() => desktopClient.quitApp()}
            title="Quit Application"
          >
            Quit
          </Button>
        </div>
      </header>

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
            onAuthenticated={handleAuthenticated}
            onSkip={() => {
              setSkippedLogin(true);
              setView('dashboard');
            }}
          />
        ) : effectiveView === 'settings' ? (
          <SettingsView
            metadata={metadata}
            backdropId={backdropId}
            onSelectBackdrop={handleSelectBackdrop}
          />
        ) : (
          <DashboardView
            snapshot={snapshot}
            metadata={metadata}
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
