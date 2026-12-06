import { useEffect, useState } from 'react';
import { ArrowRight, Check, ExternalLink, KeyRound } from 'lucide-react';
import { ANILIST_ENDPOINTS } from '../../shared';
import { AlertBanner } from '../../components/ui/AlertBanner';
import { AniListIcon } from '../../components/ui/AniListIcon';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { FormField } from '../../components/ui/FormField';

interface LoginViewProps {
  onAuthenticated: () => Promise<void>;
  onSkip: () => void;
}

export function LoginView({ onAuthenticated, onSkip }: LoginViewProps) {
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState<string>(
    ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI,
  );
  const [pinCode, setPinCode] = useState('');
  const [awaitingPin, setAwaitingPin] = useState(false);
  const [showCredentials, setShowCredentials] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!window.api) return;
    void window.api.getConfig().then((cfg) => {
      const id = cfg.anilist.clientId || '';
      const secret = cfg.anilist.clientSecret || '';
      setClientId(id);
      setClientSecret(secret);
      setRedirectUri(
        cfg.anilist.redirectUri || ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI,
      );
      if (id && secret) {
        setShowCredentials(false);
      }
    });
  }, []);

  const handleStartLogin = async () => {
    if (!window.api) return;
    if (!clientId.trim() || !clientSecret.trim()) {
      setShowCredentials(true);
      setError('Please enter your AniList Client ID and Client Secret first.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await window.api.updateConfig({
        anilist: {
          clientId: clientId.trim(),
          clientSecret: clientSecret.trim(),
          redirectUri:
            redirectUri.trim() || ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI,
        },
      });
      await window.api.startLogin();
      setAwaitingPin(true);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to open AniList login.',
      );
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyPin = async () => {
    if (!window.api) return;
    if (!pinCode.trim()) {
      setError('Please paste the authorization PIN code from AniList.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      await window.api.exchangeCode(pinCode.trim());
      setPinCode('');
      setAwaitingPin(false);
      await onAuthenticated();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Invalid authorization PIN or Redirect URI mismatch.',
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="login-container">
      <div className="login-hero">
        <div className="brand-mark" style={{ width: 48, height: 48 }}>
          <AniListIcon size={26} />
        </div>
        <h2>Connect Your AniList Account</h2>
        <p>
          Sign in once to automatically sync episodes from VLC and supported
          anime streaming sites. Your username and avatar are fetched
          automatically.
        </p>
      </div>

      <Card
        title="AniList OAuth Sign In"
        subtitle="Uses AniList PIN authorization"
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

          <details
            className="inline-details"
            open={showCredentials}
            onToggle={(e) => setShowCredentials(e.currentTarget.open)}
          >
            <summary>
              {showCredentials
                ? 'Hide AniList Developer App Credentials'
                : 'Configure AniList Developer App Credentials'}
            </summary>
            <div className="stack-sm" style={{ marginTop: 12 }}>
              <div className="grid-2">
                <FormField
                  label="Client ID"
                  value={clientId}
                  onChange={setClientId}
                  placeholder="AniList Client ID"
                />
                <FormField
                  label="Client Secret"
                  type="password"
                  value={clientSecret}
                  onChange={setClientSecret}
                  placeholder="AniList Client Secret"
                />
              </div>
              <FormField
                label="Redirect URI"
                value={redirectUri}
                onChange={setRedirectUri}
                placeholder={ANILIST_ENDPOINTS.DEFAULT_REDIRECT_URI}
                hint="Create an app at anilist.co/settings/developer with the same Redirect URI."
              />
            </div>
          </details>

          <div className="row-actions">
            <Button
              variant="primary"
              loading={loading && !awaitingPin}
              icon={<ExternalLink size={16} />}
              onClick={handleStartLogin}
            >
              Authorize with AniList
            </Button>
          </div>

          {awaitingPin && (
            <div className="stack-sm">
              <FormField
                label="Authorization PIN Code"
                value={pinCode}
                onChange={setPinCode}
                placeholder="Paste the PIN / code from your browser..."
              />
              <div className="row-actions">
                <Button
                  variant="primary"
                  loading={loading}
                  icon={<Check size={16} />}
                  onClick={handleVerifyPin}
                >
                  Verify & Sign In
                </Button>
              </div>
            </div>
          )}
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
