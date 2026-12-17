import { useEffect, useState } from 'react';
import { desktopClient, isDesktopRuntime } from '../services/desktopClient';
import { FALLBACK_APP_METADATA } from '../shared';
import type { AppMetadata } from '../shared';

export function useAppMetadata(): AppMetadata {
  const [metadata, setMetadata] = useState<AppMetadata>(FALLBACK_APP_METADATA);

  useEffect(() => {
    if (!isDesktopRuntime()) return;
    let cancelled = false;

    void desktopClient
      .getAppMetadata()
      .then((loaded) => {
        if (!cancelled) {
          setMetadata(loaded);
        }
      })
      .catch(() => {
        // Keep fallback metadata when bridge is unavailable
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return metadata;
}
