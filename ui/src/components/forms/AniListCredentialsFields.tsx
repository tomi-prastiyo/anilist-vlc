import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { FormField } from '../ui/FormField';

interface AniListCredentialsFieldsProps {
  clientId: string;
  defaultClientId: string;
  webPort: number;
  authCallbackPath: string;
  onClientIdChange: (value: string) => void;
}

export function AniListCredentialsFields({
  clientId,
  defaultClientId,
  webPort,
  authCallbackPath,
  onClientIdChange,
}: AniListCredentialsFieldsProps) {
  const [copied, setCopied] = useState(false);
  const callbackUrl = `http://127.0.0.1:${webPort}${authCallbackPath}`;

  const handleCopy = () => {
    if (!navigator.clipboard) return;
    void navigator.clipboard.writeText(callbackUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className="stack-sm">
      <FormField
        label="AniList Client ID"
        value={clientId}
        onChange={onClientIdChange}
        placeholder={defaultClientId}
        hint={`Default public Client ID (${defaultClientId}) is pre-filled and can be replaced with your own at anilist.co/settings/developer.`}
      />
      <div className="ui-field">
        <span className="ui-field-label">Local OAuth Callback URL</span>
        <div className="ui-input-wrap">
          <input
            type="text"
            className="ui-input ui-input-has-toggle"
            value={callbackUrl}
            readOnly
            aria-label="Local OAuth Callback URL"
          />
          <button
            type="button"
            className="ui-input-toggle"
            onClick={handleCopy}
            title="Copy Callback URL"
            aria-label="Copy Callback URL"
          >
            {copied ? <Check size={16} /> : <Copy size={16} />}
          </button>
        </div>
        <span className="ui-field-hint">
          Register this Redirect URL in your AniList Developer App for 1-click sign in.
        </span>
      </div>
    </div>
  );
}
