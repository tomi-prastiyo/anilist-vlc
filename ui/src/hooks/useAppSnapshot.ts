import { useCallback, useEffect, useState } from 'react';
import { desktopClient, isDesktopRuntime } from '../services/desktopClient';
import type { AppSnapshot } from '../shared';

export function useAppSnapshot() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!isDesktopRuntime()) return;
    const data = await desktopClient.getSnapshot();
    setSnapshot(data);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!isDesktopRuntime()) {
      setLoading(false);
      return;
    }

    void refresh();
    return desktopClient.onStateUpdate((nextSnapshot) => {
      setSnapshot(nextSnapshot);
      setLoading(false);
    });
  }, [refresh]);

  return { snapshot, loading, refresh };
}
