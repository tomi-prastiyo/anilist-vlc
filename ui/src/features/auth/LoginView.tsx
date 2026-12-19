import { useEffect, useState } from 'react';
import { ArrowRight, Check, ExternalLink, KeyRound } from 'lucide-react';
import appLogo from '../../assets/app-logo.png';
import { HIYORI_ASSETS } from '../../shared/hiyoriTheme';
import { desktopClient, isDesktopRuntime } from '../../services/desktopClient';
import type { AppMetadata } from '../../shared';
import { AniListCredentialsFields } from '../../components/forms/AniListCredentialsFields';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { AniListIcon } from '../../components/ui/AniListIcon';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { FormField } from '../../components/ui/FormField';

interface LoginViewProps {
  metadata: AppMetadata;
  hiyoriThemeEnabled: boolean;
  onAuthenticated: () => Promise<void>;
  onSkip: () => void;
}

export function LoginView({
  metadata,
  hiyoriThemeEnabled,
  onAuthenticated,
  onSkip,
}: LoginViewProps) {
  const { defaultClientId, webSyncPort, authCallbackPath } = metadata.defaults;
  const [clientId, setClientId] = useState(defaultClientId);
  const [webPort, setWebPort] = useState(webSyncPort);
  const [manualToken, setManualToken] = useState('');
  const [awaitingBrowser, setAwaitingBrowser] = useState(false);
  const [showCustomApp, setShowCustomApp] = useState(false);
  const [showManualFallback, setShowManualFallback] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    void desktopClient.getConfig().then((cfg) => {
      setClientId(cfg.anilist.clientId || defaultClientId);
      setWebPort(cfg.sync.webPort || webSyncPort);
    });
  }, [defaultClientId, webSyncPort]);

  const handleStartLogin = async () => {
    if (!isDesktopRuntime()) return;
    const effectiveId = clientId.trim() || defaultClientId;
    if (!effectiveId) {
      setShowCustomApp(true);
      setError('Please enter your AniList Client ID first.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await desktopClient.updateConfig({
        anilist: {
          clientId: effectiveId,
        },
      });
      await desktopClient.startLogin();
      setAwaitingBrowser(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to open AniList login.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleManualVerify = async () => {
    if (!isDesktopRuntime()) return;
    if (!manualToken.trim()) {
      setError('Please paste an AniList Access Token or full callback URL.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await desktopClient.completeTokenLogin(manualToken.trim());
      setManualToken('');
      setAwaitingBrowser(false);
      await onAuthenticated();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Invalid or expired AniList access token.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-container">
      <div className="login-showcase-card">
        {hiyoriThemeEnabled ? (
          <div className="login-showcase-portrait-wrap">
            <img
              src={HIYORI_ASSETS.sakura}
              alt="Hiyori Shiina"
              className="login-showcase-portrait"
            />
            <span className="login-hiyori-badge" aria-hidden="true">
              <AniListIcon size={15} />
            </span>
          </div>
        ) : (
          <div className="login-logo-box">
            <img
              src={appLogo}
              alt="AniList VLC Sync"
              className="login-logo-img"
            />
          </div>
        )}
        <div className="login-showcase-copy">
          <h2>Connect Your AniList Account</h2>
          <p>
            Sign in with one click to automatically sync episodes from VLC and
            supported anime streaming sites. No Client Secret required.
          </p>
        </div>
      </div>

      <Card
        title="AniList OAuth Sign In"
        subtitle="Uses AniList Implicit Grant with automatic browser callback"
        icon={<KeyRound size={18} />}
      >
        <div className="stack-md">
          {error && (
            <AlertBanner
              tone="error"
              message={error}
              onDismiss={() => setError(null)}
            />
          )}

          {awaitingBrowser && (
            <AlertBanner
              tone="info"
              message="Browser opened — click Authorize on AniList to finish signing in automatically."
              onDismiss={() => setAwaitingBrowser(false)}
            />
          )}

          <div className="row-actions">
            <Button
              variant="primary"
              loading={loading && !showManualFallback}
              icon={<ExternalLink size={16} />}
              onClick={handleStartLogin}
            >
              Sign In with AniList
            </Button>
          </div>

          <details
            className="inline-details"
            open={showCustomApp}
            onToggle={(e) => setShowCustomApp(e.currentTarget.open)}
          >
            <summary>
              {showCustomApp
                ? 'Hide AniList Client ID Settings'
                : 'Customize AniList Client ID'}
            </summary>
            <div style={{ marginTop: 12 }}>
              <AniListCredentialsFields
                clientId={clientId}
                defaultClientId={defaultClientId}
                webPort={webPort}
                authCallbackPath={authCallbackPath}
                onClientIdChange={setClientId}
              />
            </div>
          </details>

          <details
            className="inline-details"
            open={showManualFallback}
            onToggle={(e) => setShowManualFallback(e.currentTarget.open)}
          >
            <summary>Paste Access Token manually (fallback)</summary>
            <div className="stack-sm" style={{ marginTop: 12 }}>
              <FormField
                label="Access Token or Redirect URL"
                type="password"
                value={manualToken}
                onChange={setManualToken}
                placeholder="Paste your token or #access_token=... URL"
                hint="Useful if your AniList app uses the PIN redirect page instead of localhost callback."
              />
              <div className="row-actions">
                <Button
                  variant="secondary"
                  loading={loading && showManualFallback}
                  icon={<Check size={16} />}
                  onClick={handleManualVerify}
                >
                  Verify & Sign In
                </Button>
              </div>
            </div>
          </details>
        </div>
      </Card>

      <div className="row-between">
        <span className="ui-card-subtitle">
          Only want Discord Rich Presence?
        </span>
        <Button
          variant="ghost"
          size="sm"
          icon={<ArrowRight size={15} />}
          onClick={onSkip}
        >
          Continue without AniList
        </Button>
      </div>
    </div>
  );
}
